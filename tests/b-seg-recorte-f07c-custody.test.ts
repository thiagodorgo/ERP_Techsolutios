// B-SEG-RECORTE-PATIO F07c — histórico de custódia em memória: o usuário do pátio não vê outros pátios.
// O serviço e o repositório são os reais; só o leitor de alcance é dublado.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import type { PersistedUserAccessScope, UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { toCustodyHistoryListDto } from "../src/modules/impound/impound.custody-history.dto.js";
import { InMemoryImpoundCustodyHistoryRepository } from "../src/modules/impound/impound.custody-history.repository.js";
import {
  createDefaultImpoundCustodyHistoryService,
  getMemoryImpoundCustodyHistoryRepositoryForTests,
  ImpoundCustodyHistoryService,
  resetImpoundCustodyHistoryRuntimeForTests,
} from "../src/modules/impound/impound.custody-history.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";

const tenantId = randomUUID();
const [yardA, yardB, profileA, profileB, processA, processB] = Array.from({ length: 6 }, () => randomUUID()) as [string, string, string, string, string, string];
const actor: ImpoundActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read"] };

function register(repository: InMemoryImpoundCustodyHistoryRepository): void {
  const identityId = randomUUID();
  const base = { tenantId, identityId, vehiclePlate: "ABC1D23", status: "ACTIVE_CUSTODY" };
  repository.registerProcessForTests({ ...base, id: processA, yardId: yardA, profileId: profileA, yardName: "Pátio A", enteredAt: new Date("2026-05-01T10:00:00Z") });
  repository.registerProcessForTests({ ...base, id: processB, yardId: yardB, profileId: profileB, yardName: "Pátio B", enteredAt: new Date("2026-07-01T10:00:00Z") });
}

function serviceWith(...scopes: PersistedUserAccessScope[]): ImpoundCustodyHistoryService {
  const repository = new InMemoryImpoundCustodyHistoryRepository();
  register(repository);
  const reader: UserAccessScopeReader = {
    listByUserForTenant: async (userId, tenant) => (userId === actor.userId && tenant === tenantId ? scopes : []),
  };
  return new ImpoundCustodyHistoryService(repository, reader);
}

const ids = async (service: ImpoundCustodyHistoryService, processId: string) =>
  (await service.listCustodyHistory(actor, processId)).map((item) => item.id);

const notFound = (error: unknown) => {
  const { statusCode, code, reason, message } = error as { statusCode?: number; code?: string; reason?: string; message?: string };
  assert.deepEqual({ statusCode, code, reason, message }, { statusCode: 404, code: "IMPOUND_NOT_FOUND", reason: "process_not_found", message: "Custody process was not found." });
  return true;
};

test("T-F07c-SVC/get: processo de outro pátio = o mesmo 404 do inexistente, mesmo com passagem do veículo no alcance", async () => {
  const service = serviceWith({ scope_type: "YARD", yard_id: yardA });
  assert.deepEqual(await ids(service, processA), [processA]);
  await assert.rejects(service.listCustodyHistory(actor, processB), notFound);
  await assert.rejects(service.listCustodyHistory(actor, randomUUID()), notFound);
});

test("T-F07c-SVC/passagens: a passagem em outro pátio some da lista; a organização vê as duas", async () => {
  const restricted = await serviceWith({ scope_type: "YARD", yard_id: yardA }).listCustodyHistory(actor, processA);
  assert.deepEqual(restricted.map((item) => item.yardName), ["Pátio A"]);
  assert.deepEqual(await ids(serviceWith({ scope_type: "ORGANIZATION" }), processA), [processB, processA]);
});

test("T-F07c-SVC/no-grant: ator sem concessão, ou só com equipe, recebe 404", async () => {
  for (const service of [serviceWith(), serviceWith({ scope_type: "TEAM", team_id: randomUUID() })]) {
    await assert.rejects(service.listCustodyHistory(actor, processA), notFound);
  }
});

test("T-F07c-SVC/autoridade: a concessão de autoridade alcança só os processos dela", async () => {
  const service = serviceWith({ scope_type: "AUTHORITY", jurisdiction_profile_id: profileB });
  assert.deepEqual(await ids(service, processB), [processB]);
  await assert.rejects(service.listCustodyHistory(actor, processA), notFound);
});

test("T-F07c-NO-READER: sem leitor, 503 antes de qualquer consulta, inclusive para quem seria da organização", async () => {
  const calls: string[] = [];
  const service = new ImpoundCustodyHistoryService({ listCustodyHistory: async () => { calls.push("listCustodyHistory"); return []; } });
  for (const processId of [processA, processB]) {
    await assert.rejects(service.listCustodyHistory(actor, processId), (error: unknown) => {
      const { statusCode, reason } = error as { statusCode?: number; reason?: string };
      assert.deepEqual({ statusCode, reason }, { statusCode: 503, reason: "scope_reader_unavailable" });
      return true;
    });
  }
  assert.deepEqual(calls, []);
});

test("T-F07c-REG: o default em memória segue com a organização inteira e o contrato da resposta não muda", async () => {
  resetImpoundCustodyHistoryRuntimeForTests();
  register(getMemoryImpoundCustodyHistoryRepositoryForTests());
  try {
    const dto = toCustodyHistoryListDto(await (await createDefaultImpoundCustodyHistoryService()).listCustodyHistory(actor, processA));
    assert.deepEqual(dto.items.map((item) => item.id), [processB, processA]);
    const json = JSON.stringify(dto);
    for (const internal of [yardA, yardB, profileA, profileB, tenantId]) assert.equal(json.includes(internal), false, "id interno do recorte não sai na resposta");
  } finally {
    resetImpoundCustodyHistoryRuntimeForTests();
  }
});

test("T-F07c-COMPOSE: router → default → builder ligam leitor canônico e repositório no mesmo client", () => {
  const parse = (file: string) => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const collect = (root: ts.Node): string[] => {
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) found.push(`call:${node.expression.getText()}(${node.arguments.map((arg) => arg.getText()).join(",")})`);
      if (ts.isNewExpression(node)) found.push(`new:${node.expression.getText()}(${(node.arguments ?? []).map((arg) => arg.getText()).join(",")})`);
      ts.forEachChild(node, visit);
    };
    visit(root);
    return found;
  };
  const service = parse("src/modules/impound/impound.custody-history.service.ts");
  const bodyOf = (name: string): string[] => {
    const declaration = service.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(declaration, `função ${name} existe`);
    return collect(declaration);
  };
  assert.ok(bodyOf("createDefaultImpoundCustodyHistoryService").includes("call:buildPrismaImpoundCustodyHistoryService(prisma)"));
  assert.ok(
    bodyOf("buildPrismaImpoundCustodyHistoryService").includes(
      "new:ImpoundCustodyHistoryService(new RlsPrismaImpoundCustodyHistoryRepository(client),new RlsUserAccessScopeRepository(client))",
    ),
  );
  const routes = parse("src/modules/impound/impound.routes.ts");
  assert.ok(collect(routes).includes("new:ImpoundCustodyHistoryController(resolveCustodyHistoryService)"));
  assert.match(routes.text, /resolveCustodyHistoryService\s*(?::[^=;]*)?=\s*createDefaultImpoundCustodyHistoryService\b/);
});
