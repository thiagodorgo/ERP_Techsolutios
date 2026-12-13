import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { ProcessPartyService } from "../src/modules/parties/process-party.service.js";
import { ProcessDocumentService } from "../src/modules/parties/process-document.service.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import type { PartyActor } from "../src/modules/parties/party.types.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";

const tenantId = randomUUID();
const processId = randomUUID();
const yardA = randomUUID();
const yardB = randomUUID();
const actor: PartyActor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["impound:read", "impound:update", "release:process"] };
const reader = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardA }] } as unknown as UserAccessScopeReader;

function fixture() {
  const calls: string[] = [];
  const process = { id: processId, tenantId, yardId: yardB, profileId: randomUUID(), status: "ACTIVE_CUSTODY" };
  const impound = {
    findProcessById: async () => { calls.push("findProcessById"); return process; },
    listScopedProcesses: async () => [{ id: processId, yardId: yardB, profileId: process.profileId, createdAt: new Date() }],
  };
  const roles = {
    listByProcess: async () => { calls.push("listByProcess"); return []; },
    findById: async () => { calls.push("findById"); return undefined; },
  };
  const prints = { listByProcess: async () => { calls.push("listByProcessPrints"); return { items: [], nextCursor: null }; } };
  const parties = { findById: async () => undefined };
  const partyService = { list: async () => [], create: async () => { calls.push("createParty"); return {}; } };
  const gate = new ImpoundService(impound as never, undefined, reader);
  const party = new ProcessPartyService(roles as never, partyService as never, parties as never, impound as never, reader, gate);
  const document = new ProcessDocumentService(prints as never, roles as never, parties as never, impound as never, {} as never, reader, gate);
  return { party, document, calls };
}

async function denied(promise: Promise<unknown>) {
  await assert.rejects(promise, (error: unknown) => (error as { statusCode?: number; code?: string }).statusCode === 404 && (error as { code?: string }).code === "PARTY_PROCESS_NOT_FOUND");
}

test("T-F04b-SVC/list: processo B é recusado antes de ler papéis", async () => {
  const { party, calls } = fixture();
  await denied(party.list(actor, processId));
  assert.deepEqual(calls, ["findProcessById"]);
});

test("T-F04b-SVC/register: processo B é recusado antes de criar pessoa", async () => {
  const { party, calls } = fixture();
  await denied(party.register(actor, processId, { role: "OWNER" }));
  assert.deepEqual(calls, ["findProcessById"]);
});

test("T-F04b-SVC/end: processo B é recusado antes de buscar papel", async () => {
  const { party, calls } = fixture();
  await denied(party.end(actor, processId, randomUUID()));
  assert.deepEqual(calls, ["findProcessById"]);
});

test("T-F04b-SVC/document: processo B é recusado antes de impressão", async () => {
  const { document, calls } = fixture();
  await denied(document.listPrints(actor, processId, {}));
  assert.deepEqual(calls, ["findProcessById"]);
});

test("T-F04b-COMPOSE: app/router/default/builder ligam reader e ImpoundService no mesmo client", () => {
  const files = [
    "src/app.ts",
    "src/modules/parties/process-party.routes.ts",
    "src/modules/parties/process-document.routes.ts",
    "src/modules/parties/process-party.service.ts",
    "src/modules/parties/process-document.service.ts",
  ] as const;
  const expressions = new Map<string, string[]>();
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const found: string[] = [];
    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node)) found.push(`call:${node.expression.getText(source)}(${node.arguments.map((arg) => arg.getText(source)).join(",")})`);
      if (ts.isNewExpression(node)) found.push(`new:${node.expression.getText(source)}(${(node.arguments ?? []).map((arg) => arg.getText(source)).join(",")})`);
      ts.forEachChild(node, visit);
    }
    visit(source);
    expressions.set(file, found);
  }
  const app = expressions.get("src/app.ts")!;
  assert.ok(app.some((item) => item === "call:createProcessPartyRouter()"));
  assert.ok(app.some((item) => item === "call:createProcessDocumentRouter()"));
  for (const kind of ["party", "document"] as const) {
    const prefix = `src/modules/parties/process-${kind}`;
    const service = expressions.get(`${prefix}.service.ts`)!;
    const route = expressions.get(`${prefix}.routes.ts`)!;
    const pascal = kind === "party" ? "ProcessParty" : "ProcessDocument";
    assert.ok(route.some((item) => item.startsWith(`new:${pascal}Controller(resolve)`)));
    assert.ok(service.some((item) => item.startsWith(`call:buildPrisma${pascal}Service(prisma)`)));
    assert.ok(service.some((item) => item === "new:RlsUserAccessScopeRepository(client)"));
    assert.ok(service.some((item) => item === "new:ImpoundService(impound,undefined,scopeReader)"));
  }
});

// EMENDA-READER: sem reader, cada porta da fatia responde 503 scope_reader_unavailable antes de qualquer
// consulta delegada, escrita ou trilha — em memória e para um ator que seria ORGANIZATION.
test("T-F04b-NO-READER: sem reader, as portas de parties e documentos respondem 503 antes de qualquer consulta", async () => {
  const calls: string[] = [];
  const spy = (name: string, value: unknown = undefined) => async () => { calls.push(name); return value; };
  const process = { id: processId, tenantId, yardId: yardA, profileId: randomUUID(), status: "ACTIVE_CUSTODY", createdAt: new Date() };
  const impound = { findProcessById: spy("findProcessById", process), listScopedProcesses: spy("listScopedProcesses", [process]) };
  const roles = { listByProcess: spy("roles.listByProcess", []), listByParty: spy("roles.listByParty", []), findById: spy("roles.findById"), create: spy("roles.create"), end: spy("roles.end") };
  const prints = { listByProcess: spy("prints.listByProcess", { items: [], nextCursor: null }), create: spy("prints.create"), createWithAccessLog: spy("prints.createWithAccessLog") };
  const parties = { findById: spy("parties.findById"), logAccess: spy("parties.logAccess") };
  const partyService = { list: spy("partyService.list", []), create: spy("partyService.create") };
  const releases = { getActiveReleaseView: spy("releases.getActiveReleaseView") };
  const gate = { get: spy("gate.get", process) };
  const orgActor: PartyActor = { ...actor, permissions: [...actor.permissions, "parties:read_personal"] };
  const unavailable = (error: unknown) => (error as { statusCode?: number }).statusCode === 503 && (error as { code?: string }).code === "SCOPE_READER_UNAVAILABLE";
  for (const withGate of [false, true]) {
    const party = withGate
      ? new ProcessPartyService(roles as never, partyService as never, parties as never, impound as never, undefined, gate)
      : new ProcessPartyService(roles as never, partyService as never, parties as never, impound as never);
    const document = withGate
      ? new ProcessDocumentService(prints as never, roles as never, parties as never, impound as never, releases as never, undefined, gate as never)
      : new ProcessDocumentService(prints as never, roles as never, parties as never, impound as never, releases as never);
    await assert.rejects(party.list(orgActor, processId), unavailable);
    await assert.rejects(party.insights(orgActor, processId), unavailable);
    await assert.rejects(party.register(orgActor, processId, { role: "OWNER", party_id: randomUUID() }), unavailable);
    await assert.rejects(party.end(orgActor, processId, randomUUID()), unavailable);
    await assert.rejects(document.issue(orgActor, processId, "DRIVER_TERM", {}), unavailable);
    await assert.rejects(document.registerPrint(orgActor, processId, "DRIVER_TERM", {}), unavailable);
    await assert.rejects(document.listPrints(orgActor, processId, {}), unavailable);
  }
  assert.deepEqual(calls, []);
});
